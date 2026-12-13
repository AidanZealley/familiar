import { useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useDialogPage, useDialogs } from '@/lib/dialogs'
import { useFamiliar } from '@/lib/familiar'
import { Journal } from './components/journal'
import { PromptSection } from './components/prompt-section'
import { SubjectList } from './components/subject-list'
import { SubjectPage } from './components/subject-page'
import type { MemoryPagesProps } from './types'

/**
 * A Familiar's memory, in the model's own terms: its subjects (each a page
 * of notes with a profile), its journal, and the prompt section it always
 * sees. The subject the dialog's page names opens in place of them all.
 */
export const MemoryPages = ({ familiar }: MemoryPagesProps) => {
  const memory = useFamiliar((state) => state.memory)
  const [tab, setTab] = useState('subjects')
  const page = useDialogPage()
  const { showCategory } = useDialogs()
  const subject = memory?.subjects.find((each) => each.id === page)

  if (!memory) {
    return null
  }
  if (subject) {
    return <SubjectPage familiar={familiar} subject={subject} />
  }

  return (
    <Tabs
      value={tab}
      onValueChange={(value: string) => setTab(value)}
      className="gap-4"
    >
      <TabsList>
        <TabsTrigger value="subjects">Subjects</TabsTrigger>
        <TabsTrigger value="journal">Journal</TabsTrigger>
        <TabsTrigger value="prompt">Prompt</TabsTrigger>
      </TabsList>
      <TabsContent value="subjects">
        <SubjectList
          familiar={familiar}
          subjects={memory.subjects}
          onOpen={(id) => void showCategory('memory', id)}
        />
      </TabsContent>
      <TabsContent value="journal">
        <Journal familiar={familiar} months={memory.months} />
      </TabsContent>
      <TabsContent value="prompt">
        <PromptSection familiar={familiar} memory={memory} />
      </TabsContent>
    </Tabs>
  )
}
